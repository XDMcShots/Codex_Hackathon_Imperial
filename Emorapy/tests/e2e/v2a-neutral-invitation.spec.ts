import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { Client } from "pg";

import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";

type RelationshipOverview = Readonly<{
  data: Readonly<{
    proposal: Readonly<{
      id: string;
      version: number;
      currentActorDecision: "accept" | "decline" | null;
      relationshipId: string | null;
    }> | null;
    candidate: Readonly<{ id: string }> | null;
  }>;
}>;

type CommandEnvelope<T> = Readonly<{ data: T }>;

// History that can no longer be joined keeps the full disclosure paragraph.
const progressiveReviewCopy =
  "Looking at this page does not join the Room or approve anything. Choosing Join with Emorapy on request approves this Room's starting setting: either of you can ask Emorapy by writing @Emorapy. Choosing Join, just the two of us starts without Emorapy replies. Neither choice shares anything private or approves later changes, and you can decline without giving a reason.";

// UX-009J: a joinable invitation shows the same disclosure elements, with each
// choice's meaning beside that choice.
const progressiveDisclosures = [
  "Looking at this page does not join the Room or approve anything.",
  "Approves this Room's starting setting: either of you can ask Emorapy by writing @Emorapy.",
  "Starts without Emorapy replies.",
  "Neither choice shares anything private or approves later changes.",
] as const;

async function expectProgressiveDisclosure(page: Page) {
  for (const text of progressiveDisclosures) {
    await expect(page.getByText(text, { exact: true })).toBeVisible();
  }
  await expect(
    page.getByRole("button", { name: "Decline without a reason" }),
  ).toBeVisible();
}

for (const mode of ["mention", "human_only", "legacy"] as const) {
  test(`[EMO-ACTIVE-042] discloses and confirms only the selected invitation authority (${mode})`, async ({
    baseURL,
    browser,
  }) => {
    if (!baseURL) throw new Error("Playwright base URL is required.");
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    try {
      const page = await daniel.newPage();
      await Promise.all([
        startSession(await maya.newPage(), "Maya"),
        startSession(page, "Daniel"),
      ]);
      await ensureLinked(maya, daniel);
      const invitation = await createSentInvitation(
        maya,
        crypto.randomUUID(),
        mode !== "legacy",
      );
      const decisions: unknown[] = [];
      await page.route(
        `**/api/invitations/${invitation.id}/decisions`,
        async (route) => {
          decisions.push(route.request().postDataJSON());
          await route.continue();
        },
      );
      await page.goto(`/invites/${invitation.id}`);
      if (mode === "legacy") {
        await expect(
          page.getByText(/Joining changes participation only/),
        ).toBeVisible();
        await expect(
          page.getByText(progressiveDisclosures[0], { exact: false }),
        ).toHaveCount(0);
      } else {
        await expectProgressiveDisclosure(page);
        await expect(
          page.getByText(/Joining changes participation only/),
        ).toHaveCount(0);
        const snapshot = await page
          .getByRole("region", { name: /invited you/ })
          .ariaSnapshot();
        for (const text of progressiveDisclosures) {
          expect(snapshot).toContain(text);
        }
      }
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      const choice = page.getByRole("button", {
        name:
          mode === "legacy"
            ? "Join this process"
            : mode === "mention"
              ? "Join with Emorapy on request"
              : "Join, just the two of us",
        exact: true,
      });
      await choice.focus();
      await expect(choice).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(
        page.getByRole("heading", { name: "Confirm joining" }),
      ).toBeVisible();
      await expect(
        page.getByText(
          mode === "mention"
            ? /You approve this Room's starting setting, Emorapy on request/
            : mode === "human_only"
              ? /Emorapy will not reply in this Room/
              : /You will become a participant/,
        ),
      ).toBeVisible();
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      expect(decisions).toEqual([]);
      const before = await daniel.request.get(
        `/api/invitations/${invitation.id}`,
      );
      expect(before.status()).toBe(200);
      expect((await before.json()).data.status).toBe("sent");
      await choice.click();
      const confirmed = page.waitForResponse(
        (response) =>
          response
            .url()
            .endsWith(`/api/invitations/${invitation.id}/decisions`) &&
          response.request().method() === "POST",
      );
      await page.getByRole("button", { name: "Confirm decision" }).click();
      expect((await confirmed).status()).toBe(200);
      expect(decisions).toEqual([
        {
          invitationVersion: invitation.version,
          decision: "join",
          ...(mode === "legacy" ? {} : { roomMode: mode }),
        },
      ]);
      await expect(
        page.getByRole("link", {
          name: mode === "legacy" ? "Begin private preparation" : "Open Room",
          exact: true,
        }),
      ).toBeVisible();
      if (mode !== "legacy") {
        const room = await daniel.request.get(
          `/api/cases/${invitation.caseId}/room`,
        );
        expect(room.status()).toBe(200);
        const view = (await room.json()).data;
        expect(view.charter.mode).toBe(
          mode === "mention" ? "mention" : "listen",
        );
        expect(view.messages).toEqual([]);
      }
      await expect(page.locator("body")).not.toContainText("MAYA_V2B_PRIVATE");
    } finally {
      await maya.close();
      await daniel.close();
    }
  });
}

test("[EMO-ACTIVE-042] retains accurate disclosure after a stale confirmation without approving the replacement", async ({
  baseURL,
  browser,
}) => {
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  try {
    const page = await daniel.newPage();
    await Promise.all([
      startSession(await maya.newPage(), "Maya"),
      startSession(page, "Daniel"),
    ]);
    await ensureLinked(maya, daniel);
    const invitation = await createSentInvitation(
      maya,
      crypto.randomUUID(),
      true,
    );
    await page.goto(`/invites/${invitation.id}`);
    await page
      .getByRole("button", { name: "Join with Emorapy on request" })
      .click();
    expect(
      (
        await maya.request.post(
          `/api/invitations/${invitation.id}/withdrawal`,
          {
            headers: { "Idempotency-Key": crypto.randomUUID() },
            data: { expectedVersion: 1 },
          },
        )
      ).status(),
    ).toBe(200);
    expect(
      (
        await maya.request.post(`/api/invitations/${invitation.id}/renewal`, {
          headers: { "Idempotency-Key": crypto.randomUUID() },
          data: {
            expectedVersion: 1,
            expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
          },
        })
      ).status(),
    ).toBe(200);
    const rejected = page.waitForResponse((response) =>
      response.url().endsWith(`/api/invitations/${invitation.id}/decisions`),
    );
    await page.getByRole("button", { name: "Confirm decision" }).click();
    expect((await rejected).status()).toBe(409);
    await expect(page.locator('[aria-live="polite"]')).not.toBeEmpty();
    await expectProgressiveDisclosure(page);
    const current = await daniel.request.get(
      `/api/invitations/${invitation.id}`,
    );
    expect((await current.json()).data).toMatchObject({
      version: 2,
      status: "sent",
    });
    await page.reload();
    await expectProgressiveDisclosure(page);
    await expect(
      page.getByRole("heading", { name: "Confirm joining" }),
    ).toHaveCount(0);
  } finally {
    await maya.close();
    await daniel.close();
  }
});

test("[EMO-ACTIVE-042] expired progressive history cannot turn the disclosure into an available join", async ({
  baseURL,
  browser,
}) => {
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  try {
    const page = await daniel.newPage();
    await Promise.all([
      startSession(await maya.newPage(), "Maya"),
      startSession(page, "Daniel"),
    ]);
    await ensureLinked(maya, daniel);
    const invitation = await createSentInvitation(
      maya,
      crypto.randomUUID(),
      true,
    );
    const environment = parseTestDatabaseEnvironment(process.env);
    const client = new Client({ connectionString: environment.DATABASE_URL });
    await client.connect();
    try {
      const result = await client.query(
        "update case_invitation_versions v set created_at=now()-interval '2 days', expires_at=now()-interval '1 day' from case_invitations i where v.invitation_id=$1 and v.version=$2 and i.id=v.invitation_id and i.fixture_namespace=$3",
        [invitation.id, invitation.version, environment.DEMO_FIXTURE_NAMESPACE],
      );
      expect(result.rowCount).toBe(1);
    } finally {
      await client.end();
    }
    await page.goto(`/invites/${invitation.id}`);
    await expect(
      page.getByText(progressiveReviewCopy, { exact: true }),
    ).toBeVisible();
    await expect(page.getByText(/This invitation expired/)).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Join|Confirm decision/ }),
    ).toHaveCount(0);
  } finally {
    await maya.close();
    await daniel.close();
  }
});

for (const progressive of [false, true]) {
  test(`[EMO-ACTIVE-041] recovers the current owner invitation after a committed renewal loses its acknowledgement (${progressive ? "progressive" : "compatibility"})`, async ({
    baseURL,
    browser,
  }) => {
    if (!baseURL) throw new Error("Playwright base URL is required.");
    const maya = await browser.newContext({ baseURL });
    const daniel = await browser.newContext({ baseURL });
    try {
      const page = await maya.newPage();
      await Promise.all([
        startSession(page, "Maya"),
        startSession(await daniel.newPage(), "Daniel"),
      ]);
      await ensureLinked(maya, daniel);
      const invitation = await createSentInvitation(
        maya,
        crypto.randomUUID(),
        progressive,
      );
      const withdrawal = await maya.request.post(
        `/api/invitations/${invitation.id}/withdrawal`,
        {
          headers: { "Idempotency-Key": crypto.randomUUID() },
          data: { expectedVersion: invitation.version },
        },
      );
      expect(withdrawal.status()).toBe(200);
      const actor = (await (await maya.request.get("/api/me")).json()).data.id;
      await page.goto(`/cases/${invitation.caseId}/invite`);
      const requests: { key: string; body: string; actor: string }[] = [];
      let committedSnapshot: unknown;
      await page.route(
        `**/api/invitations/${invitation.id}/renewal`,
        async (route) => {
          requests.push({
            key: route.request().headers()["idempotency-key"]!,
            body: route.request().postData()!,
            actor: route.request().headers()["x-emorapy-expected-principal"]!,
          });
          const committed = await route.fetch();
          expect(committed.status()).toBe(200);
          const result = await committed.json();
          expect(result.data.version).toBe(2);
          if (requests.length > 1) {
            expect(result.receipt.idempotencyStatus).toBe("replayed");
            await route.fulfill({ response: committed });
            return;
          }
          expect(result.receipt.idempotencyStatus).toBe("created");
          committedSnapshot = await invitationEffects(invitation, progressive);
          if (progressive)
            await route.fulfill({
              status: 200,
              contentType: "application/json",
              body: "truncated{",
            });
          else await route.abort("failed");
        },
      );
      await page
        .getByRole("button", { name: "Renew invitation", exact: true })
        .click();
      await page
        .getByRole("button", { name: "Confirm action", exact: true })
        .click();
      await expect(
        page.getByRole("heading", {
          name: "Invitation action could not be confirmed",
        }),
      ).toBeVisible();
      await expect(
        page.getByText(/earlier action may still finish/i),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Renew invitation", exact: true }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Send one neutral reminder" }),
      ).toHaveCount(0);
      expect(requests).toHaveLength(1);
      expect(await invitationEffects(invitation, progressive)).toEqual(
        committedSnapshot,
      );
      await page.getByRole("button", { name: "Retry same action" }).click();
      await expect(page.getByText(/Action confirmed/)).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Send one neutral reminder" }),
      ).toBeVisible();
      expect(requests).toHaveLength(2);
      expect(requests[1]).toEqual(requests[0]);
      expect(requests[0]?.actor).toBe(actor);
      expect(
        Date.parse(JSON.parse(requests[0]!.body).expiresAt),
      ).toBeGreaterThan(Date.now());
      expect(await invitationEffects(invitation, progressive)).toEqual(
        committedSnapshot,
      );
      const wrongActor = await daniel.request.get(
        `/api/cases/${invitation.caseId}/invitation`,
      );
      expect(wrongActor.status()).toBe(404);
      const unauthenticated = await browser.newContext({ baseURL });
      try {
        expect(
          (
            await unauthenticated.request.get(
              `/api/cases/${invitation.caseId}/invitation`,
            )
          ).status(),
        ).toBe(401);
        expect(
          (
            await unauthenticated.request.post(
              `/api/invitations/${invitation.id}/renewal`,
              {
                headers: { "Idempotency-Key": crypto.randomUUID() },
                data: {
                  expectedVersion: 2,
                  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
                },
              },
            )
          ).status(),
        ).toBe(401);
      } finally {
        await unauthenticated.close();
      }
      const owner = await maya.request.get(
        `/api/cases/${invitation.caseId}/invitation`,
      );
      expect((await owner.json()).data).toMatchObject({
        version: 2,
        status: "sent",
        reminderStatus: "not_sent",
      });
      await page.reload();
      await expect(
        page.getByRole("button", { name: "Send one neutral reminder" }),
      ).toBeVisible();
      expect(requests).toHaveLength(2);
    } finally {
      await maya.close();
      await daniel.close();
    }
  });
}

async function invitationEffects(
  invitation: { id: string; caseId: string },
  progressive: boolean,
) {
  const environment = parseTestDatabaseEnvironment(process.env);
  const client = new Client({ connectionString: environment.DATABASE_URL });
  await client.connect();
  try {
    const result = await client.query(
      `select
      (select count(*)::int from case_invitation_versions where invitation_id=$1) as versions,
      (select count(*)::int from operation_receipts where target_id=$1 and command_type='case_invitation.renew') as receipts,
      (select count(*)::int from in_product_notifications where target_id=$1 and target_version=2 and kind='initial') as notifications,
      (select count(*)::int from case_invitation_reminders where invitation_id=$1 and invitation_version=2) as reminders,
      (select count(*)::int from case_invitation_decisions where invitation_id=$1 and invitation_version=2) as decisions`,
      [invitation.id],
    );
    expect(result.rows[0]).toEqual({
      versions: 2,
      receipts: 1,
      notifications: 1,
      reminders: 0,
      decisions: 0,
    });
    const charters = await client.query(
      `select c.id, c.status, c.mode,
      (select count(*)::int from room_charter_decisions d where d.charter_version_id=c.id) as approvals,
      (select count(*)::int from room_charter_decisions d where d.charter_version_id=c.id and d.participant_user_id=i.inviter_user_id and d.decision='approve') as inviter_approvals
      from case_invitation_versions v join case_invitations i on i.id=v.invitation_id
      join room_charter_versions c on c.id=v.bound_charter_version_id
      where v.invitation_id=$1 and v.version=2`,
      [invitation.id],
    );
    if (progressive) {
      expect(charters.rows).toHaveLength(1);
      expect(charters.rows[0]).toMatchObject({
        status: "pending",
        mode: "mention",
        approvals: 1,
        inviter_approvals: 1,
      });
    } else expect(charters.rows).toEqual([]);
    const participants = await client.query(
      "select * from case_participants where case_id=$1 order by user_id",
      [invitation.caseId],
    );
    const cases = await client.query("select * from repair_cases where id=$1", [
      invitation.caseId,
    ]);
    return {
      counts: result.rows,
      charters: charters.rows,
      participants: participants.rows,
      cases: cases.rows,
    };
  } finally {
    await client.end();
  }
}

test("[EMO-ACTIVE-041] keeps exact renewal identity through failed readback and explicit retry", async ({
  baseURL,
  browser,
}) => {
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  try {
    const page = await maya.newPage();
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    await ensureLinked(maya, daniel);
    const invitation = await createSentInvitation(
      maya,
      crypto.randomUUID(),
      true,
    );
    expect(
      (
        await maya.request.post(
          `/api/invitations/${invitation.id}/withdrawal`,
          {
            headers: { "Idempotency-Key": crypto.randomUUID() },
            data: { expectedVersion: 1 },
          },
        )
      ).status(),
    ).toBe(200);
    const ownerUrl = `/api/cases/${invitation.caseId}/invitation`;
    const oldRead = await (await maya.request.get(ownerUrl)).json();
    const clockStart = Date.now() - 60_000;
    await page.clock.setFixedTime(clockStart);
    await page.goto(`/cases/${invitation.caseId}/invite`);
    let reads = 0;
    await page.route(`**${ownerUrl}`, async (route) => {
      reads += 1;
      if (reads === 1) await route.abort("failed");
      else await route.fulfill({ json: oldRead });
    });
    const actor = (await (await maya.request.get("/api/me")).json()).data.id;
    const requests: { key: string; body: string; actor: string }[] = [];
    let committedSnapshot: unknown;
    await page.route(
      `**/api/invitations/${invitation.id}/renewal`,
      async (route) => {
        requests.push({
          key: route.request().headers()["idempotency-key"]!,
          body: route.request().postData()!,
          actor: route.request().headers()["x-emorapy-expected-principal"]!,
        });
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        if (requests.length === 1) {
          committedSnapshot = await invitationEffects(invitation, true);
          await route.abort("failed");
        } else {
          expect((await response.json()).receipt.idempotencyStatus).toBe(
            "replayed",
          );
          await route.fulfill({ response });
        }
      },
    );
    await page
      .getByRole("button", { name: "Renew invitation", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Confirm action", exact: true })
      .click();
    await expect(
      page.getByRole("heading", {
        name: "Invitation action could not be confirmed",
      }),
    ).toBeVisible();
    await expect(page.getByText("Daniel", { exact: true })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Renew invitation", exact: true }),
    ).toHaveCount(0);
    await expect(page.getByRole("status")).toBeFocused();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page
      .getByRole("button", { name: "Check invitation status", exact: true })
      .click();
    await expect(
      page.getByRole("heading", {
        name: "Invitation action could not be confirmed",
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Renew invitation", exact: true }),
    ).toHaveCount(0);
    expect(requests).toHaveLength(1);
    await page.clock.setFixedTime(clockStart + 5_000);
    await page.getByRole("button", { name: "Retry same action" }).click();
    await expect(page.getByText(/Action confirmed/)).toBeVisible();
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual(requests[0]);
    expect(requests[0]?.actor).toBe(actor);
    expect(await invitationEffects(invitation, true)).toEqual(
      committedSnapshot,
    );
    const original = JSON.parse(requests[0]!.body);
    const mismatch = await maya.request.post(
      `/api/invitations/${invitation.id}/renewal`,
      {
        headers: { "Idempotency-Key": requests[0]!.key },
        data: {
          ...original,
          expiresAt: new Date(
            Date.parse(original.expiresAt) - 1000,
          ).toISOString(),
        },
      },
    );
    expect(mismatch.status()).toBe(409);
    expect((await mismatch.json()).error.code).toBe("duplicate_mismatch");
    expect(await invitationEffects(invitation, true)).toEqual(
      committedSnapshot,
    );
  } finally {
    await maya.close();
    await daniel.close();
  }
});

test("[EMO-ACTIVE-041] removes the cached invitation when authentication is lost during recovery", async ({
  baseURL,
  browser,
}) => {
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  try {
    const page = await maya.newPage();
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    await ensureLinked(maya, daniel);
    const invitation = await createSentInvitation(maya, crypto.randomUUID());
    await page.goto(`/cases/${invitation.caseId}/invite`);
    await page.route(
      `**/api/invitations/${invitation.id}/reminder`,
      async (route) => {
        await maya.clearCookies();
        await route.abort("failed");
      },
    );
    await page
      .getByRole("button", { name: "Send one neutral reminder" })
      .click();
    const ownerRead = page.waitForResponse((response) =>
      response.url().includes(`/api/cases/${invitation.caseId}/invitation`),
    );
    await page
      .getByRole("button", { name: "Confirm action", exact: true })
      .click();
    expect((await ownerRead).status()).toBe(401);
    await expect(
      page.getByRole("heading", { name: "Sign in to continue" }),
    ).toBeVisible();
    await expect(page.getByText("Daniel", { exact: true })).toBeHidden();
    await expect(
      page.getByRole("button", {
        name: /reminder|withdraw|renew|Check status/i,
      }),
    ).toHaveCount(0);
    await startSession(page, "Daniel");
    const denied = await daniel.request.get(
      `/api/cases/${invitation.caseId}/invitation`,
    );
    expect(denied.status()).toBe(404);
  } finally {
    await maya.close();
    await daniel.close();
  }
});

async function startSession(page: Page, name: "Maya" | "Daniel") {
  await page.goto("/local/session");
  await page.getByRole("button", { name: `Open ${name}'s account` }).click();
  await expect(page).toHaveURL(/\/home$/);
}

async function overview(context: BrowserContext) {
  const response = await context.request.get("/api/relationships");
  expect(response.status()).toBe(200);
  return (await response.json()) as RelationshipOverview;
}

async function ensureLinked(
  mayaContext: BrowserContext,
  danielContext: BrowserContext,
) {
  let mayaView = await overview(mayaContext);
  if (!mayaView.data.proposal) {
    const candidateId = mayaView.data.candidate?.id;
    if (!candidateId) throw new Error("Expected link candidate.");
    expect(
      (
        await mayaContext.request.post("/api/relationships", {
          headers: { "Idempotency-Key": "v2a_browser_link" },
          data: {
            inviteeUserId: candidateId,
            neutralLabel: "Repair partners",
            expiresAt: "2099-08-01T23:59:59.000Z",
          },
        })
      ).status(),
    ).toBe(200);
    mayaView = await overview(mayaContext);
  }
  if (!mayaView.data.proposal?.currentActorDecision) {
    expect(
      (
        await mayaContext.request.post(
          `/api/relationships/${mayaView.data.proposal!.id}/decisions`,
          {
            data: {
              proposalVersion: mayaView.data.proposal!.version,
              expectedVersion: mayaView.data.proposal!.version,
              decision: "accept",
            },
          },
        )
      ).status(),
    ).toBe(200);
  }
  const danielView = await overview(danielContext);
  if (
    !danielView.data.proposal?.relationshipId &&
    !danielView.data.proposal?.currentActorDecision
  ) {
    expect(
      (
        await danielContext.request.post(
          `/api/relationships/${danielView.data.proposal!.id}/decisions`,
          {
            data: {
              proposalVersion: danielView.data.proposal!.version,
              expectedVersion: danielView.data.proposal!.version,
              decision: "accept",
            },
          },
        )
      ).status(),
    ).toBe(200);
  }
}

async function createSentInvitation(
  mayaContext: BrowserContext,
  identity: string,
  progressive = false,
) {
  const createdResponse = await mayaContext.request.post("/api/cases", {
    headers: { "Idempotency-Key": `${identity}_case` },
    data: progressive
      ? { entryMode: "progressive_room", neutralTopic: "A plan that changed" }
      : {
          privateTitle: "MAYA_V2B_PRIVATE_TITLE_CANARY",
          neutralTopic: "A plan that changed",
          incidentPrompt: "MAYA_V2B_PRIVATE_INCIDENT_CANARY",
          desiredOutcome: "MAYA_V2B_PRIVATE_OUTCOME_CANARY",
          readiness: "ready_for_structure",
        },
  });
  expect(createdResponse.status()).toBe(200);
  const created = (await createdResponse.json()) as CommandEnvelope<{
    id: string;
    version: number;
  }>;
  const sentResponse = await mayaContext.request.post(
    `/api/cases/${created.data.id}/invitations`,
    {
      headers: { "Idempotency-Key": `${identity}_send` },
      data: {
        expectedCaseVersion: created.data.version,
        expiresAt: new Date(
          Date.now() + 6 * 24 * 60 * 60 * 1_000,
        ).toISOString(),
      },
    },
  );
  expect(sentResponse.status()).toBe(200);
  const sent = (await sentResponse.json()) as CommandEnvelope<{
    id: string;
    caseId: string;
    version: number;
  }>;
  return sent.data;
}

test("[EMO-INV-CASE-001][EMO-INV-CASE-005][FR-INV-001][NFR-PRIV-001] sends only a neutral exact invitation to the derived partner", async ({
  baseURL,
  browser,
}) => {
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();
  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    await ensureLinked(mayaContext, danielContext);

    const unsafeCase = await mayaContext.request.post("/api/cases", {
      headers: { "Idempotency-Key": "v8b15-unsafe-topic-case" },
      data: {
        privateTitle: "MAYA_UNSAFE_TOPIC_PRIVATE_TITLE",
        neutralTopic: "You always ruin every plan.",
        incidentPrompt: "MAYA_UNSAFE_TOPIC_PRIVATE_INCIDENT",
        desiredOutcome: "MAYA_UNSAFE_TOPIC_PRIVATE_OUTCOME",
        readiness: "drafting",
      },
    });
    expect(unsafeCase.status()).toBe(400);
    expect(await unsafeCase.json()).toMatchObject({
      error: { code: "invalid_request", retryable: false },
    });

    const createdResponse = await mayaContext.request.post("/api/cases", {
      headers: { "Idempotency-Key": "v2a_neutral_invitation_case" },
      data: {
        privateTitle: "MAYA_INVITE_TITLE_CANARY",
        neutralTopic: "A plan that changed",
        incidentPrompt: "MAYA_INVITE_INCIDENT_CANARY",
        desiredOutcome: "MAYA_INVITE_OUTCOME_CANARY",
        readiness: "drafting",
      },
    });
    expect(createdResponse.status()).toBe(200);
    const created = (await createdResponse.json()) as CommandEnvelope<{
      id: string;
    }>;
    const caseId = created.data.id;
    await mayaPage.goto(`/cases/${caseId}/prepare`);

    await mayaPage
      .getByRole("link", { name: "Review neutral invitation" })
      .click();
    await expect(
      mayaPage.getByRole("heading", {
        name: "Here's what Daniel will see.",
      }),
    ).toBeVisible();
    await expect(
      mayaPage.getByText("A plan that changed", { exact: true }),
    ).toBeVisible();
    await expect(mayaPage.getByText("Daniel", { exact: true })).toBeVisible();
    await expect(mayaPage.locator("body")).not.toContainText(
      "MAYA_INVITE_TITLE_CANARY",
    );
    await expect(mayaPage.locator("body")).not.toContainText(
      "MAYA_INVITE_INCIDENT_CANARY",
    );
    await expect(mayaPage.locator("body")).not.toContainText(
      "MAYA_INVITE_OUTCOME_CANARY",
    );

    const forged = await mayaContext.request.post(
      `/api/cases/${caseId}/invitations`,
      {
        headers: { "Idempotency-Key": "v2a_forged_recipient" },
        data: {
          expectedCaseVersion: 1,
          expiresAt: new Date(
            Date.now() + 6 * 24 * 60 * 60 * 1_000,
          ).toISOString(),
          intendedUserId: "00000000-0000-4000-8000-000000000001",
        },
      },
    );
    expect(forged.status()).toBe(400);

    await mayaContext.setOffline(true);
    await mayaPage.getByRole("button", { name: "Send invitation" }).click();
    await expect(
      mayaPage.getByRole("heading", {
        name: "Invitation status could not be confirmed",
      }),
    ).toBeVisible();
    await mayaContext.setOffline(false);
    await mayaPage
      .getByRole("button", { name: "Retry same invitation" })
      .click();
    await expect(
      mayaPage.getByRole("heading", { name: "Invitation sent." }),
    ).toBeVisible();

    await danielPage.goto("/home");
    const currentInvitation = await mayaContext.request.get(
      `/api/cases/${caseId}/invitation`,
    );
    expect(currentInvitation.status()).toBe(200);
    const invitationId = (await currentInvitation.json()).data.id as string;
    // UX-010B: the newest Room invitation is Home's one "Needs you" hero.
    const invitationNotice = danielPage.getByRole("region", {
      name: "Needs you",
    });
    await expect(
      invitationNotice.getByRole("heading", {
        name: "Maya invited you to a Room",
      }),
    ).toBeVisible();
    await expect(danielPage.locator("body")).not.toContainText(
      "MAYA_INVITE_INCIDENT_CANARY",
    );
    await invitationNotice
      .locator(`a[href="/invites/${invitationId}"]`)
      .click();
    await expect(
      danielPage.getByRole("heading", {
        name: "Maya invited you to talk in a shared Room.",
      }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("term").filter({ hasText: "Current state" }),
    ).toHaveCount(0);
    await expect(
      danielPage.getByRole("button", { name: "Join this process" }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("button", { name: "Decline without a reason" }),
    ).toBeVisible();

    await danielPage.setViewportSize({ width: 320, height: 800 });
    await danielPage.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    expect(
      await danielPage.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    const axe = await new AxeBuilder({ page: danielPage }).analyze();
    expect(
      axe.violations.filter(
        (violation) =>
          violation.impact === "critical" || violation.impact === "serious",
      ),
    ).toEqual([]);
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});

test("[EMO-INV-CASE-002][EMO-PRI-CASE-005][FR-INV-002][NFR-PRIV-001] joins into an isolated equal-principal preparation lane", async ({
  baseURL,
  browser,
}) => {
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();
  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    await ensureLinked(mayaContext, danielContext);
    const invitation = await createSentInvitation(
      mayaContext,
      "v2b_browser_join",
    );

    await danielPage.goto(`/invites/${invitation.id}`);
    await danielPage.getByRole("button", { name: "Join this process" }).click();
    await expect(
      danielPage.getByRole("heading", { name: "Confirm joining" }),
    ).toBeVisible();
    await danielContext.setOffline(true);
    await danielPage.getByRole("button", { name: "Confirm decision" }).click();
    await expect(
      danielPage.getByText(
        "Your decision did not finish. Review the current invitation before trying again.",
      ),
    ).toBeVisible();
    await danielContext.setOffline(false);
    await danielPage.getByRole("button", { name: "Confirm decision" }).click();
    await expect(
      danielPage.getByText("You joined this case.", { exact: false }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("link", { name: "Begin private preparation" }),
    ).toBeVisible();
    await expect(
      danielPage.getByRole("button", { name: "Join this process" }),
    ).toHaveCount(0);
    await expect(danielPage.locator("body")).not.toContainText(
      "MAYA_V2B_PRIVATE_INCIDENT_CANARY",
    );

    const partnerPreparation = await danielContext.request.get(
      `/api/cases/${invitation.caseId}/preparation`,
    );
    expect(partnerPreparation.status()).toBe(200);
    expect(await partnerPreparation.json()).toMatchObject({
      data: {
        caseRole: "partner",
        version: 1,
        privateTitle: "",
        incidentPrompt: "",
        desiredOutcome: "",
      },
    });

    await danielPage
      .getByRole("link", { name: "Begin private preparation" })
      .click();
    await expect(danielPage).toHaveURL(
      new RegExp(`/cases/${invitation.caseId}/prepare$`),
    );
    await expect(
      danielPage.getByRole("heading", {
        name: "Prepare privately before sharing anything.",
      }),
    ).toBeVisible();
    // UX-009I: a fixed topic is read-only text, not a disabled control.
    await expect(
      danielPage.getByRole("radiogroup", { name: "Neutral topic" }),
    ).toHaveCount(0);
    await expect(danielPage.locator("body")).not.toContainText(
      "MAYA_V2B_PRIVATE_TITLE_CANARY",
    );
    await danielPage
      .getByLabel("Private title")
      .fill("DANIEL_V2C_PRIVATE_TITLE_CANARY");
    await danielPage
      .getByLabel("What happened from your view?")
      .fill("DANIEL_V2C_PRIVATE_INCIDENT_CANARY");
    await danielPage
      .getByLabel("What would feel useful?")
      .fill("DANIEL_V2C_PRIVATE_OUTCOME_CANARY");
    await danielPage
      .getByLabel("Private readiness")
      .selectOption("ready_for_structure");
    await danielPage
      .getByRole("button", { name: "Save private draft" })
      .click();
    await expect(
      danielPage.getByText("Saved privately.", { exact: true }),
    ).toBeVisible();

    const partnerStructure = await danielContext.request.post(
      `/api/cases/${invitation.caseId}/structure/runs`,
      {
        headers: { "Idempotency-Key": "v2c_browser_partner_structure" },
        data: { expectedCaseVersion: 2 },
      },
    );
    expect(partnerStructure.status()).toBe(200);
    const partnerItems = (
      (await partnerStructure.json()) as {
        data: { items: { id: string; version: number; itemType: string }[] };
      }
    ).data.items;
    const observation = partnerItems.find(
      (item) => item.itemType === "observation",
    );
    if (!observation) throw new Error("Expected partner observation.");
    expect(
      (
        await danielContext.request.patch(
          `/api/cases/${invitation.caseId}/structure/items/${observation.id}`,
          {
            headers: { "Idempotency-Key": "v2c_browser_partner_confirm" },
            data: { expectedVersion: observation.version, action: "confirm" },
          },
        )
      ).status(),
    ).toBe(200);
    expect(
      (
        await danielContext.request.post(
          `/api/cases/${invitation.caseId}/capsules/runs`,
          {
            headers: { "Idempotency-Key": "v2c_browser_partner_capsule" },
            data: {
              expectedCaseVersion: 2,
              sourceItemIds: [observation.id],
            },
          },
        )
      ).status(),
    ).toBe(200);

    const creatorReadback = await mayaContext.request.get(
      `/api/cases/${invitation.caseId}/preparation`,
    );
    expect(await creatorReadback.text()).not.toContain("DANIEL_V2C_PRIVATE");
    await mayaPage.goto(`/cases/${invitation.caseId}/invite`);
    await expect(
      mayaPage.getByRole("heading", { name: "Daniel joined the Room." }),
    ).toBeVisible();
    await expect(mayaPage.locator("body")).not.toContainText(
      "MAYA_V2B_PRIVATE_INCIDENT_CANARY",
    );
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});

test("[EMO-INV-CASE-003][FR-INV-002] declines without a reason or private signal", async ({
  baseURL,
  browser,
}) => {
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();
  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    await ensureLinked(mayaContext, danielContext);
    const invitation = await createSentInvitation(
      mayaContext,
      "v2b_browser_decline",
    );

    await danielPage.goto(`/invites/${invitation.id}`);
    await danielPage
      .getByRole("button", { name: "Decline without a reason" })
      .click();
    await expect(
      danielPage.getByRole("heading", { name: "Confirm decline" }),
    ).toBeVisible();
    await expect(danielPage.getByRole("textbox")).toHaveCount(0);
    await danielPage.getByRole("button", { name: "Confirm decision" }).click();
    await expect(
      danielPage.getByText("No reason was requested or shared.", {
        exact: false,
      }),
    ).toBeVisible();
    await mayaPage.goto(`/cases/${invitation.caseId}/invite`);
    await expect(
      mayaPage.getByRole("heading", {
        name: "Daniel declined this invitation.",
      }),
    ).toBeVisible();
    await expect(mayaPage.locator("body")).not.toContainText(/reason|canary/i);
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});

test("[EMO-INV-CASE-004][FR-INV-003][FR-NOT-001] reminds once, withdraws, and renews an exact version", async ({
  baseURL,
  browser,
}) => {
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const mayaContext = await browser.newContext({ baseURL });
  const danielContext = await browser.newContext({ baseURL });
  const mayaPage = await mayaContext.newPage();
  const danielPage = await danielContext.newPage();
  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    await ensureLinked(mayaContext, danielContext);
    const invitation = await createSentInvitation(
      mayaContext,
      "v2b_browser_renew",
    );

    await mayaPage.goto(`/cases/${invitation.caseId}/invite`);
    await mayaPage
      .getByRole("button", { name: "Send one neutral reminder" })
      .click();
    await expect(
      mayaPage.getByRole("heading", { name: "Confirm neutral reminder" }),
    ).toBeVisible();
    await mayaPage.getByRole("button", { name: "Confirm action" }).click();
    await expect(
      mayaPage.getByRole("button", { name: "Send one neutral reminder" }),
    ).toHaveCount(0);

    await mayaPage.getByRole("button", { name: "Withdraw invitation" }).click();
    await expect(
      mayaPage.getByRole("heading", { name: "Confirm withdraw" }),
    ).toBeVisible();
    await mayaPage.getByRole("button", { name: "Confirm action" }).click();
    await expect(
      mayaPage.getByRole("heading", { name: "You withdrew this invitation." }),
    ).toBeVisible();

    await mayaPage.getByRole("button", { name: "Renew invitation" }).click();
    await expect(
      mayaPage.getByRole("heading", { name: "Confirm renew" }),
    ).toBeVisible();
    await mayaPage.getByRole("button", { name: "Confirm action" }).click();
    await expect(
      mayaPage.getByRole("button", { name: "Send one neutral reminder" }),
    ).toBeVisible();

    const currentResponse = await mayaContext.request.get(
      `/api/cases/${invitation.caseId}/invitation`,
    );
    expect(currentResponse.status()).toBe(200);
    const current = (await currentResponse.json()) as CommandEnvelope<{
      version: number;
      status: string;
      reminderStatus: string;
    }>;
    expect(current.data).toMatchObject({
      version: 2,
      status: "sent",
      reminderStatus: "not_sent",
    });
    const staleDecision = await danielContext.request.post(
      `/api/invitations/${invitation.id}/decisions`,
      {
        headers: { "Idempotency-Key": "v2b_browser_stale_v1" },
        data: { invitationVersion: 1, decision: "join" },
      },
    );
    expect(staleDecision.status()).toBe(409);
    await danielPage.goto(`/invites/${invitation.id}`);
    await expect(
      danielPage.getByRole("button", { name: "Join this process" }),
    ).toBeVisible();
  } finally {
    await mayaContext.close();
    await danielContext.close();
  }
});
