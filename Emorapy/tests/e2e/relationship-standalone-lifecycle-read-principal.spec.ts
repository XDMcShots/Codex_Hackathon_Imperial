import { test } from "./support/isolated-fictional-app";
import { expect } from "@playwright/test";
import type { RelationshipLifecycleReadModel } from "@/shared/contracts/relationship";
import { createActiveRoom, startSession } from "./support/active-room";

test("[ACTIVE-083] standalone lifecycle refresh must bind its mounted actor", async ({
  isolatedFixture: { origin: baseURL },
  browser,
}) => {
  test.setTimeout(60_000);
  const identity = `standalone_lifecycle_read_${Date.now()}`;
  const maya = await browser.newContext({ baseURL });
  const daniel = await browser.newContext({ baseURL });
  const page = await maya.newPage();
  try {
    await Promise.all([
      startSession(page, "Maya"),
      startSession(await daniel.newPage(), "Daniel"),
    ]);
    const { caseId } = await createActiveRoom(maya, daniel, identity);
    const room = (
      await (await maya.request.get(`/api/cases/${caseId}/room`)).json()
    ).data;
    const mayaId = (await (await maya.request.get("/api/me")).json()).data
      .id as string;
    const danielId = (await (await daniel.request.get("/api/me")).json()).data
      .id as string;
    const rel = (
      await (
        await maya.request.get(
          `/api/relationships/${room.relationshipId}/lifecycle`,
        )
      ).json()
    ).data as RelationshipLifecycleReadModel;
    const paused = await maya.request.post(
      `/api/relationships/${rel.id}/pause`,
      {
        headers: { "Idempotency-Key": `${identity}_pause` },
        data: { expectedVersion: rel.version },
      },
    );
    expect(paused.status()).toBe(200);
    const pausedState = (await paused.json())
      .data as RelationshipLifecycleReadModel;
    const created = await maya.request.post(
      `/api/relationships/${rel.id}/resume-proposals`,
      {
        headers: { "Idempotency-Key": `${identity}_proposal` },
        data: {
          expectedRelationshipVersion: pausedState.version,
          expiresAt: new Date(Date.now() + 86400_000).toISOString(),
        },
      },
    );
    expect(created.status()).toBe(200);
    const proposal = (await created.json())
      .data as RelationshipLifecycleReadModel;
    if (!proposal.resumeProposal)
      throw new Error("Expected fictional resume proposal");
    const accepted = await daniel.request.post(
      `/api/relationships/${rel.id}/resume-proposals/${proposal.resumeProposal.id}/decisions`,
      {
        headers: { "Idempotency-Key": `${identity}_accept` },
        data: {
          proposalVersion: proposal.resumeProposal.version,
          expectedRelationshipVersion: proposal.version,
          decision: "accept",
        },
      },
    );
    expect(accepted.status()).toBe(200);
    const read = async (context: typeof maya) => {
      const response = await context.request.get(
        `/api/relationships/${rel.id}/lifecycle`,
      );
      expect(response.status()).toBe(200);
      return (await response.json()).data as RelationshipLifecycleReadModel;
    };
    const mayaView = await read(maya);
    const danielView = await read(daniel);
    expect(mayaView.resumeProposal?.currentActorDecision).toBeNull();
    expect(danielView.resumeProposal?.currentActorDecision).toBe("accept");
    expect(mayaView.otherParticipant.id).toBe(danielId);
    expect(danielView.otherParticipant.id).toBe(mayaId);
    await page.goto("/relationship");
    await page.getByText("Connection", { exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Refresh status" }),
    ).toBeVisible();
    // First prove a same-actor refresh remains usable and actor-relative.
    const captures: Array<{
      status: number;
      expectedHeader: string | undefined;
      data: RelationshipLifecycleReadModel | null;
    }> = [];
    await page.route(
      `**/api/relationships/${rel.id}/lifecycle`,
      async (route) => {
        const expectedHeader = route.request().headers()[
          "x-emorapy-expected-principal"
        ];
        const response = await route.fetch();
        const data =
          response.status() === 200
            ? ((await response.json()).data as RelationshipLifecycleReadModel)
            : null;
        captures.push({ status: response.status(), expectedHeader, data });
        await route.fulfill({ response });
      },
    );
    const refresh = page.getByRole("button", { name: "Refresh status" });
    await refresh.click();
    await expect.poll(() => captures.length).toBe(1);
    const sameActor = captures[0];
    if (!sameActor) throw new Error("Expected same-actor read");
    expect(sameActor.status).toBe(200);
    expect(sameActor.expectedHeader).toBe(mayaId);
    expect(sameActor.data?.resumeProposal?.currentActorDecision).toBeNull();
    expect(sameActor.data?.otherParticipant.id).toBe(danielId);

    expect(
      (
        await maya.request.post("/api/demo/session", {
          data: { fictionalPrincipalKey: "daniel" },
        })
      ).status(),
    ).toBe(200);
    expect((await (await maya.request.get("/api/me")).json()).data.id).toBe(
      danielId,
    );
    await refresh.click();
    await expect.poll(() => captures.length).toBe(2);
    const switchedActor = captures[1];
    if (!switchedActor) throw new Error("Expected switched-actor read");
    expect(switchedActor.status).toBe(401);
    expect(switchedActor.expectedHeader).toBe(mayaId);
    expect(switchedActor.data).toBeNull();
    await expect(
      page.getByRole("heading", { name: "Sign in to continue" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Reload and sign in" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Refresh status" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("heading", {
        name: "Shared activity with Daniel is paused.",
      }),
    ).toHaveCount(0);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
  }
});
