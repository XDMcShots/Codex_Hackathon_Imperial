import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  relationshipPrincipal: vi.fn(),
  appendPrivateMessage: vi.fn(),
  runPrivateConversation: vi.fn(),
  runPrivateReflection: vi.fn(),
  sendRoomMessage: vi.fn(),
  sendRoomMessageById: vi.fn(),
  requestSharedIntervention: vi.fn(),
  requestSharedGuideIntervention: vi.fn(),
  decideProposal: vi.fn(),
  sendInvitation: vi.fn(),
  decideInvitation: vi.fn(),
  scheduleAccountAnalytics: vi.fn(),
  scheduleProductAnalyticsFailure: vi.fn(),
}));

vi.mock("@/server/analytics/analytics-runtime", () => ({
  scheduleAccountAnalytics: dependencies.scheduleAccountAnalytics,
  scheduleProductAnalyticsFailure: dependencies.scheduleProductAnalyticsFailure,
}));

vi.mock("@/server/http/authenticated-route", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/server/http/authenticated-route")
  >()),
  authenticatedRoutePrincipal: dependencies.principal,
}));

vi.mock("@/server/http/relationship-route", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/server/http/relationship-route")
  >()),
  relationshipRoutePrincipal: dependencies.relationshipPrincipal,
}));

vi.mock("@/server/domain/private/private-conversation-runtime", () => ({
  getPrivateConversationRuntime: () => ({
    environment: { APP_ENV: "test" },
    service: {
      appendHumanMessage: dependencies.appendPrivateMessage,
      runPrivateConversation: dependencies.runPrivateConversation,
      runPrivateReflection: dependencies.runPrivateReflection,
    },
  }),
}));

vi.mock("@/server/domain/room/room-runtime", () => ({
  getRoomRuntime: () => ({
    environment: { APP_ENV: "test" },
    service: {
      sendMessage: dependencies.sendRoomMessage,
      sendMessageByRoomId: dependencies.sendRoomMessageById,
    },
    sharedInterventionService: {
      request: dependencies.requestSharedIntervention,
    },
    sharedGuideInterventionService: {
      request: dependencies.requestSharedGuideIntervention,
    },
  }),
}));

vi.mock("@/server/domain/relationship/relationship-runtime", () => ({
  getRelationshipRuntime: () => ({
    service: { decideProposal: dependencies.decideProposal },
  }),
}));

vi.mock("@/server/domain/invitation/invitation-runtime", () => ({
  getInvitationRuntime: () => ({
    service: {
      send: dependencies.sendInvitation,
      decide: dependencies.decideInvitation,
    },
  }),
}));

import { POST as postPrivateMessage } from "@/app/api/private/threads/[threadId]/messages/route";
import { POST as postPrivateRun } from "@/app/api/private/threads/[threadId]/runs/route";
import { POST as postRoomMessage } from "@/app/api/rooms/[roomId]/messages/route";
import { POST as postCaseMessage } from "@/app/api/cases/[caseId]/messages/route";
import { POST as postIntervention } from "@/app/api/cases/[caseId]/interventions/route";
import { POST as postGuide } from "@/app/api/cases/[caseId]/interventions/guide/route";
import { POST as postRelationshipDecision } from "@/app/api/relationships/[proposalId]/decisions/route";
import { POST as postInvitationSend } from "@/app/api/cases/[caseId]/invitations/route";
import { POST as postInvitationDecision } from "@/app/api/invitations/[invitationId]/decisions/route";
import { ApplicationError } from "@/shared/contracts/application-error";

const actorA = "00000000-0000-4000-8000-000000000001";
const actorB = "00000000-0000-4000-8000-000000000002";
const threadId = "00000000-0000-4000-8000-000000000101";
const caseId = "00000000-0000-4000-8000-000000000102";
const roomId = "00000000-0000-4000-8000-000000000103";
const proposalId = "00000000-0000-4000-8000-000000000104";
const invitationId = "00000000-0000-4000-8000-000000000105";
const messageId = "00000000-0000-4000-8000-000000000201";
const sourceMessageId = "00000000-0000-4000-8000-000000000202";
const runId = "00000000-0000-4000-8000-000000000203";
const operationId = "00000000-0000-4000-8000-000000000204";
const occurredAt = "2026-10-23T12:34:56.000Z";
const idempotencyKey = "ana001-route-test-0001";
const privateCanary = "PRIVATE_CONTENT_CANARY";
const sharedCanary = "SHARED_CONTENT_CANARY";

function request(url: string, body: unknown, expectedPrincipal?: string) {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Idempotency-Key": idempotencyKey,
  });
  if (expectedPrincipal) {
    headers.set("X-Emorapy-Expected-Principal", expectedPrincipal);
  }
  return new NextRequest(`http://localhost${url}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

const privateContext = {
  params: Promise.resolve({ threadId }),
};
const caseContext = {
  params: Promise.resolve({ caseId }),
};
const roomContext = {
  params: Promise.resolve({ roomId }),
};
const proposalContext = {
  params: Promise.resolve({ proposalId }),
};
const invitationContext = {
  params: Promise.resolve({ invitationId }),
};

function receipt(idempotencyStatus: "created" | "replayed" = "created") {
  return {
    operationId,
    commandType: "synthetic.test",
    targetId: caseId,
    resultingVersion: 2,
    idempotencyStatus,
    committedAt: occurredAt,
  };
}

function observedEvents() {
  return dependencies.scheduleAccountAnalytics.mock.calls.map(
    ([input]) => input,
  );
}

function expectSingleEvent(expected: unknown) {
  expect(observedEvents()).toEqual([expected]);
}

beforeEach(() => {
  vi.resetAllMocks();
  dependencies.principal.mockResolvedValue({ id: actorA });
  dependencies.relationshipPrincipal.mockResolvedValue({ id: actorA });
  dependencies.appendPrivateMessage.mockResolvedValue({
    messageId,
    idempotencyStatus: "created",
    thread: {
      id: threadId,
      version: 2,
      messages: [
        { id: sourceMessageId, createdAt: "2026-10-23T12:30:00.000Z" },
        { id: messageId, createdAt: occurredAt, text: privateCanary },
      ],
    },
  });
  dependencies.runPrivateConversation.mockResolvedValue({
    id: threadId,
    version: 3,
    idempotencyStatus: "created",
    runId,
    latestRun: {
      id: runId,
      taskId: "AI-PRI-CONVERSE-001",
      status: "validated",
      completedAt: occurredAt,
      output: privateCanary,
    },
  });
  dependencies.runPrivateReflection.mockResolvedValue({
    id: threadId,
    version: 3,
    idempotencyStatus: "created",
    runId,
    latestRun: {
      id: runId,
      taskId: "AI-PRI-REFLECT-001",
      status: "validated",
      completedAt: occurredAt,
    },
  });
  dependencies.sendRoomMessage.mockResolvedValue({
    room: { id: roomId, lastMessage: sharedCanary },
    receipt: receipt(),
  });
  dependencies.sendRoomMessageById.mockResolvedValue({
    room: { id: roomId, lastMessage: sharedCanary },
    receipt: receipt(),
  });
  dependencies.requestSharedIntervention.mockResolvedValue({
    result: {
      roomVersion: 4,
      message: { id: messageId, status: "saved", text: sharedCanary },
    },
    receipt: receipt(),
  });
  dependencies.requestSharedGuideIntervention.mockResolvedValue({
    result: {
      roomVersion: 4,
      message: { id: messageId, status: "saved", text: sharedCanary },
    },
    receipt: receipt(),
  });
  dependencies.decideProposal.mockResolvedValue({
    proposal: { id: proposalId, status: "confirmed", summary: sharedCanary },
    receipt: receipt(),
  });
  dependencies.sendInvitation.mockResolvedValue({
    invitation: {
      id: invitationId,
      status: "sent",
      recipientLabel: sharedCanary,
    },
    receipt: receipt(),
  });
  dependencies.decideInvitation.mockResolvedValue({
    invitation: { id: invitationId, status: "joined", room: sharedCanary },
    receipt: receipt(),
  });
});

describe("[EMO-ANA-ROUTES-001][NFR-PRIV-002] product route observations", () => {
  it("uses the exact saved private message timestamp and excludes message content", async () => {
    const response = await postPrivateMessage(
      request(`/api/private/threads/${threadId}/messages`, {
        text: privateCanary,
        clientMessageId: "private-client-message-0001",
        expectedThreadVersion: 1,
      }),
      privateContext,
    );

    expect(response.status).toBe(200);
    expectSingleEvent({
      principalId: actorA,
      event: "human_message_saved",
      properties: { surface: "private" },
      occurredAt,
      sourceKey: messageId,
      sourceOutcome: "committed",
    });
    expect(JSON.stringify(observedEvents())).not.toContain(privateCanary);
  });

  it("observes only a validated private conversation reply", async () => {
    const response = await postPrivateRun(
      request(`/api/private/threads/${threadId}/runs`, {
        sourceMessageId,
        taskId: "AI-PRI-CONVERSE-001",
      }),
      privateContext,
    );

    expect(response.status).toBe(200);
    expectSingleEvent({
      principalId: actorA,
      event: "ai_reply_published",
      properties: {
        surface: "private",
        latencyBucket: "unknown",
        capabilityState: "available",
      },
      occurredAt,
      sourceKey: runId,
      sourceOutcome: "committed",
    });
    expect(JSON.stringify(observedEvents())).not.toContain(privateCanary);
  });

  it("does not observe reflection or withheld output, and labels replayed runs", async () => {
    await postPrivateRun(
      request(`/api/private/threads/${threadId}/runs`, {
        sourceMessageId,
        taskId: "AI-PRI-REFLECT-001",
      }),
      privateContext,
    );
    dependencies.scheduleAccountAnalytics.mockClear();

    dependencies.runPrivateConversation.mockResolvedValueOnce({
      id: threadId,
      version: 3,
      idempotencyStatus: "created",
      runId,
      latestRun: {
        id: runId,
        taskId: "AI-PRI-CONVERSE-001",
        status: "withheld",
        completedAt: occurredAt,
      },
    });
    await postPrivateRun(
      request(`/api/private/threads/${threadId}/runs`, {
        sourceMessageId,
        taskId: "AI-PRI-CONVERSE-001",
      }),
      privateContext,
    );
    expect(dependencies.scheduleAccountAnalytics).not.toHaveBeenCalled();

    dependencies.runPrivateConversation.mockResolvedValueOnce({
      id: threadId,
      version: 3,
      idempotencyStatus: "replayed",
      runId,
      latestRun: {
        id: runId,
        taskId: "AI-PRI-CONVERSE-001",
        status: "validated",
        completedAt: occurredAt,
      },
    });
    await postPrivateRun(
      request(`/api/private/threads/${threadId}/runs`, {
        sourceMessageId,
        taskId: "AI-PRI-CONVERSE-001",
      }),
      privateContext,
    );
    expect(observedEvents()).toEqual([
      expect.objectContaining({ sourceOutcome: "replayed" }),
    ]);
  });

  it.each([
    ["room ID route", postRoomMessage, roomContext],
    ["case alias route", postCaseMessage, caseContext],
  ] as const)(
    "observes shared human messages on the %s",
    async (_label, post, context) => {
      const response = await post(
        request(
          `/api/shared/messages`,
          {
            text: sharedCanary,
            clientMessageId: messageId,
            facilitatorRequested: false,
            requestKind: null,
            replyTo: null,
          },
          actorA,
        ),
        context as never,
      );

      expect(response.status).toBe(200);
      expectSingleEvent({
        principalId: actorA,
        event: "human_message_saved",
        properties: { surface: "shared" },
        occurredAt,
        sourceKey: operationId,
        sourceOutcome: "committed",
      });
      expect(JSON.stringify(observedEvents())).not.toContain(sharedCanary);
    },
  );

  it("does not treat a declined or replayed relationship decision as a new link", async () => {
    dependencies.decideProposal.mockResolvedValueOnce({
      proposal: { id: proposalId, status: "declined" },
      receipt: receipt(),
    });
    await postRelationshipDecision(
      request(`/api/relationships/${proposalId}/decisions`, {
        proposalVersion: 1,
        expectedVersion: 1,
        decision: "decline",
      }),
      proposalContext,
    );

    dependencies.decideProposal.mockResolvedValueOnce({
      proposal: { id: proposalId, status: "confirmed" },
      receipt: receipt("replayed"),
    });
    await postRelationshipDecision(
      request(`/api/relationships/${proposalId}/decisions`, {
        proposalVersion: 1,
        expectedVersion: 1,
        decision: "accept",
      }),
      proposalContext,
    );

    expect(dependencies.scheduleAccountAnalytics).not.toHaveBeenCalled();
  });

  it("does not classify a declined relationship or secondary reflection failure as a core-link/reply failure", async () => {
    dependencies.decideProposal.mockRejectedValueOnce(
      new ApplicationError("conflict"),
    );
    await postRelationshipDecision(
      request(`/api/relationships/${proposalId}/decisions`, {
        proposalVersion: 1,
        expectedVersion: 1,
        decision: "decline",
      }),
      proposalContext,
    );
    dependencies.runPrivateReflection.mockRejectedValueOnce(
      new ApplicationError("internal_failure"),
    );
    await postPrivateRun(
      request(`/api/private/threads/${threadId}/runs`, {
        sourceMessageId,
        taskId: "AI-PRI-REFLECT-001",
      }),
      privateContext,
    );
    expect(dependencies.scheduleProductAnalyticsFailure).not.toHaveBeenCalled();
  });

  it("observes returned shared AI publications and suppresses a null guide result", async () => {
    const response = await postIntervention(
      request(`/api/cases/${caseId}/interventions`, {
        directMentionMessageId: messageId,
        expectedRoomVersion: 2,
        expectedCharterVersion: 1,
      }),
      caseContext,
    );
    expect(response.status).toBe(200);
    expectSingleEvent({
      principalId: actorA,
      event: "ai_reply_published",
      properties: {
        surface: "shared",
        latencyBucket: "unknown",
        capabilityState: "available",
      },
      occurredAt,
      sourceKey: operationId,
      sourceOutcome: "committed",
    });
    expect(JSON.stringify(observedEvents())).not.toContain(sharedCanary);

    dependencies.scheduleAccountAnalytics.mockClear();
    dependencies.requestSharedGuideIntervention.mockResolvedValueOnce(null);
    const noGuide = await postGuide(
      request(`/api/cases/${caseId}/interventions/guide`, {
        directMentionMessageId: messageId,
        selectedMessageId: sourceMessageId,
        expectedRoomVersion: 2,
        expectedCharterVersion: 1,
      }),
      caseContext,
    );
    expect(noGuide.status).toBe(204);
    expect(dependencies.scheduleAccountAnalytics).not.toHaveBeenCalled();
  });

  it.each([
    [actorA, actorB],
    [actorB, actorA],
  ])(
    "attributes the relationship link to the final confirmer (%s, then %s)",
    async (firstActor, finalActor) => {
      dependencies.relationshipPrincipal.mockResolvedValueOnce({
        id: firstActor,
      });
      dependencies.decideProposal.mockResolvedValueOnce({
        proposal: { id: proposalId, status: "accepted_by_one" },
        receipt: receipt(),
      });
      const first = await postRelationshipDecision(
        request(`/api/relationships/${proposalId}/decisions`, {
          proposalVersion: 1,
          expectedVersion: 1,
          decision: "accept",
        }),
        proposalContext,
      );
      expect(first.status).toBe(200);
      expect(dependencies.scheduleAccountAnalytics).not.toHaveBeenCalled();

      dependencies.relationshipPrincipal.mockResolvedValueOnce({
        id: finalActor,
      });
      dependencies.decideProposal.mockResolvedValueOnce({
        proposal: {
          id: proposalId,
          status: "confirmed",
          summary: sharedCanary,
        },
        receipt: receipt(),
      });
      const final = await postRelationshipDecision(
        request(`/api/relationships/${proposalId}/decisions`, {
          proposalVersion: 1,
          expectedVersion: 2,
          decision: "accept",
        }),
        proposalContext,
      );

      expect(final.status).toBe(200);
      expectSingleEvent({
        principalId: finalActor,
        event: "relationship_linked",
        properties: {},
        occurredAt,
        sourceKey: operationId,
        sourceOutcome: "committed",
      });
      expect(JSON.stringify(observedEvents())).not.toContain(sharedCanary);
    },
  );

  it.each([
    [actorA, actorB],
    [actorB, actorA],
  ])(
    "keeps invitation send and join attributed to their own actors (%s, then %s)",
    async (sender, invitee) => {
      dependencies.principal.mockResolvedValueOnce({ id: sender });
      const sent = await postInvitationSend(
        request(`/api/cases/${caseId}/invitations`, {
          expectedCaseVersion: 1,
          expiresAt: "2026-11-23T12:34:56.000Z",
        }),
        caseContext,
      );
      expect(sent.status).toBe(200);

      dependencies.principal.mockResolvedValueOnce({ id: invitee });
      const joined = await postInvitationDecision(
        request(`/api/invitations/${invitationId}/decisions`, {
          invitationVersion: 1,
          decision: "join",
          roomMode: "mention",
        }),
        invitationContext,
      );
      expect(joined.status).toBe(200);
      expect(observedEvents()).toEqual([
        {
          principalId: sender,
          event: "room_invitation_sent",
          properties: {},
          occurredAt,
          sourceKey: operationId,
          sourceOutcome: "committed",
        },
        {
          principalId: invitee,
          event: "room_invitation_accepted",
          properties: {},
          occurredAt,
          sourceKey: operationId,
          sourceOutcome: "committed",
        },
      ]);
      expect(JSON.stringify(observedEvents())).not.toContain(sharedCanary);
    },
  );

  it("does not report a decline as an accepted invitation", async () => {
    dependencies.decideInvitation.mockResolvedValueOnce({
      invitation: { id: invitationId, status: "declined" },
      receipt: receipt(),
    });
    const response = await postInvitationDecision(
      request(`/api/invitations/${invitationId}/decisions`, {
        invitationVersion: 1,
        decision: "decline",
      }),
      invitationContext,
    );

    expect(response.status).toBe(200);
    expect(dependencies.scheduleAccountAnalytics).not.toHaveBeenCalled();
  });

  it("reports allowlisted service failures only after actor and request validation", async () => {
    dependencies.appendPrivateMessage.mockRejectedValueOnce(
      new ApplicationError("conflict"),
    );
    const failed = await postPrivateMessage(
      request(`/api/private/threads/${threadId}/messages`, {
        text: privateCanary,
        clientMessageId: "private-client-message-0001",
        expectedThreadVersion: 1,
      }),
      privateContext,
    );
    expect(failed.status).toBe(409);
    expect(dependencies.scheduleProductAnalyticsFailure).toHaveBeenCalledWith({
      principalId: actorA,
      operation: "private_message_save",
      surface: "private",
      sourceKey: expect.any(String),
      error: expect.any(ApplicationError),
      capabilityState: "available",
    });
    const [failureObservation] =
      dependencies.scheduleProductAnalyticsFailure.mock.calls[0] ?? [];
    expect(failureObservation.sourceKey).not.toBe(actorA);
    expect(
      JSON.stringify(dependencies.scheduleProductAnalyticsFailure.mock.calls),
    ).not.toContain(privateCanary);

    dependencies.scheduleProductAnalyticsFailure.mockClear();
    dependencies.appendPrivateMessage.mockClear();
    const invalid = await postPrivateMessage(
      request(`/api/private/threads/${threadId}/messages`, {
        text: privateCanary,
        clientMessageId: "private-client-message-0001",
        expectedThreadVersion: 0,
      }),
      privateContext,
    );
    expect(invalid.status).toBe(400);
    expect(dependencies.appendPrivateMessage).not.toHaveBeenCalled();
    expect(dependencies.scheduleProductAnalyticsFailure).not.toHaveBeenCalled();

    dependencies.principal.mockRejectedValueOnce(
      new ApplicationError("unauthenticated"),
    );
    const denied = await postPrivateMessage(
      request(`/api/private/threads/${threadId}/messages`, {
        text: privateCanary,
        clientMessageId: "private-client-message-0001",
        expectedThreadVersion: 1,
      }),
      privateContext,
    );
    expect(denied.status).toBe(401);
    expect(dependencies.appendPrivateMessage).not.toHaveBeenCalled();
    expect(dependencies.scheduleProductAnalyticsFailure).not.toHaveBeenCalled();
  });

  const privateFailureCanary = "PRIVATE_FAILURE_CONTENT_CANARY";
  const sharedFailureCanary = "SHARED_FAILURE_CONTENT_CANARY";
  const failureCases: ReadonlyArray<{
    name: string;
    operation:
      | "private_ai_run"
      | "shared_message_save"
      | "shared_ai_run"
      | "relationship_link"
      | "room_invitation_send"
      | "room_invitation_accept";
    surface: "private" | "shared";
    reject(error: ApplicationError): void;
    invoke(): Promise<Response>;
  }> = [
    {
      name: "private conversation run",
      operation: "private_ai_run",
      surface: "private",
      reject: (error) =>
        dependencies.runPrivateConversation.mockRejectedValueOnce(error),
      invoke: () =>
        postPrivateRun(
          request(`/api/private/threads/${threadId}/runs`, {
            sourceMessageId,
            taskId: "AI-PRI-CONVERSE-001",
          }),
          privateContext,
        ),
    },
    {
      name: "room message save",
      operation: "shared_message_save",
      surface: "shared",
      reject: (error) =>
        dependencies.sendRoomMessageById.mockRejectedValueOnce(error),
      invoke: () =>
        postRoomMessage(
          request(
            `/api/rooms/${roomId}/messages`,
            {
              text: sharedFailureCanary,
              clientMessageId: messageId,
              facilitatorRequested: false,
              requestKind: null,
              replyTo: null,
            },
            actorA,
          ),
          roomContext,
        ),
    },
    {
      name: "case message save",
      operation: "shared_message_save",
      surface: "shared",
      reject: (error) =>
        dependencies.sendRoomMessage.mockRejectedValueOnce(error),
      invoke: () =>
        postCaseMessage(
          request(
            `/api/cases/${caseId}/messages`,
            {
              text: sharedFailureCanary,
              clientMessageId: messageId,
              facilitatorRequested: false,
              requestKind: null,
              replyTo: null,
            },
            actorA,
          ),
          caseContext,
        ),
    },
    {
      name: "direct intervention",
      operation: "shared_ai_run",
      surface: "shared",
      reject: (error) =>
        dependencies.requestSharedIntervention.mockRejectedValueOnce(error),
      invoke: () =>
        postIntervention(
          request(`/api/cases/${caseId}/interventions`, {
            directMentionMessageId: messageId,
            expectedRoomVersion: 2,
            expectedCharterVersion: 1,
          }),
          caseContext,
        ),
    },
    {
      name: "guide intervention",
      operation: "shared_ai_run",
      surface: "shared",
      reject: (error) =>
        dependencies.requestSharedGuideIntervention.mockRejectedValueOnce(
          error,
        ),
      invoke: () =>
        postGuide(
          request(`/api/cases/${caseId}/interventions/guide`, {
            directMentionMessageId: messageId,
            selectedMessageId: sourceMessageId,
            expectedRoomVersion: 2,
            expectedCharterVersion: 1,
          }),
          caseContext,
        ),
    },
    {
      name: "relationship confirmation",
      operation: "relationship_link",
      surface: "shared",
      reject: (error) =>
        dependencies.decideProposal.mockRejectedValueOnce(error),
      invoke: () =>
        postRelationshipDecision(
          request(`/api/relationships/${proposalId}/decisions`, {
            proposalVersion: 1,
            expectedVersion: 1,
            decision: "accept",
          }),
          proposalContext,
        ),
    },
    {
      name: "invitation send",
      operation: "room_invitation_send",
      surface: "shared",
      reject: (error) =>
        dependencies.sendInvitation.mockRejectedValueOnce(error),
      invoke: () =>
        postInvitationSend(
          request(`/api/cases/${caseId}/invitations`, {
            expectedCaseVersion: 1,
            expiresAt: "2026-11-23T12:34:56.000Z",
          }),
          caseContext,
        ),
    },
    {
      name: "invitation acceptance",
      operation: "room_invitation_accept",
      surface: "shared",
      reject: (error) =>
        dependencies.decideInvitation.mockRejectedValueOnce(error),
      invoke: () =>
        postInvitationDecision(
          request(`/api/invitations/${invitationId}/decisions`, {
            invitationVersion: 1,
            decision: "join",
            roomMode: "mention",
          }),
          invitationContext,
        ),
    },
  ];

  it.each(failureCases)(
    "$name maps service failure to the fixed analytics contract without changing the API error",
    async (failureCase) => {
      const error = new ApplicationError("conflict", {
        currentVersion: 8,
        currentState: "active",
        availableActions: ["refresh"],
      });
      failureCase.reject(error);
      const response = await failureCase.invoke();

      expect(response.status).toBe(409);
      const responseBody = await response.json();
      expect(responseBody).toEqual({
        error: {
          code: "conflict",
          message: "This action conflicts with the current state.",
          retryable: false,
          recoveryContractVersion: "provider_recovery.v1",
          recoveryScope: "application",
          recoveryDisposition: "none",
          mayCauseAdditionalProviderExposure: false,
          requestId: expect.any(String),
          currentVersion: 8,
          currentState: "active",
          availableActions: ["refresh"],
        },
      });
      expect(
        dependencies.scheduleProductAnalyticsFailure,
      ).toHaveBeenCalledOnce();
      expect(dependencies.scheduleProductAnalyticsFailure).toHaveBeenCalledWith(
        {
          principalId: actorA,
          operation: failureCase.operation,
          surface: failureCase.surface,
          sourceKey: expect.any(String),
          error,
          capabilityState: "available",
        },
      );
      const [failureObservation] =
        dependencies.scheduleProductAnalyticsFailure.mock.calls[0] ?? [];
      expect(failureObservation.sourceKey).toBe(responseBody.error.requestId);
      expect(failureObservation.sourceKey).not.toBe(actorA);
      expect(
        JSON.stringify(dependencies.scheduleProductAnalyticsFailure.mock.calls),
      ).not.toMatch(
        new RegExp(`${privateFailureCanary}|${sharedFailureCanary}`),
      );
    },
  );
});
