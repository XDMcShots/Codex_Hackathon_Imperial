import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  principal: vi.fn(),
  getOutcome: vi.fn(),
  write: vi.fn(),
  skip: vi.fn(),
  reportCompletion: vi.fn(),
  getLearning: vi.fn(),
  generate: vi.fn(),
  edit: vi.fn(),
  decide: vi.fn(),
  withdraw: vi.fn(),
  createProposal: vi.fn(),
  editProposal: vi.fn(),
}));

vi.mock("@/server/http/authenticated-route", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/server/http/authenticated-route")
  >()),
  authenticatedRoutePrincipal: dependencies.principal,
}));
vi.mock("@/server/domain/outcomes/outcome-runtime", () => ({
  getOutcomeRuntime: () => ({ service: dependencies }),
}));
vi.mock("@/server/domain/memory/private-learning-runtime", () => ({
  getPrivateLearningRuntime: () => ({
    service: dependencies,
    environment: { APP_ENV: "test" },
  }),
}));
vi.mock("@/server/domain/memory/shared-memory-runtime", () => ({
  getSharedMemoryRuntime: () => ({ service: dependencies }),
}));

import { GET as getOutcome } from "@/app/api/cases/[caseId]/outcome/route";
import { POST as writeOutcome } from "@/app/api/cases/[caseId]/outcomes/route";
import { POST as skipOutcome } from "@/app/api/cases/[caseId]/outcomes/[outcomeId]/skip/route";
import { POST as reportCompletion } from "@/app/api/cases/[caseId]/repair-plans/[planId]/completion-reports/route";
import { GET as getLearning } from "@/app/api/cases/[caseId]/learning/route";
import { POST as generate } from "@/app/api/cases/[caseId]/learning/runs/route";
import { POST as editLearning } from "@/app/api/cases/[caseId]/learning/proposals/[proposalId]/edits/route";
import { POST as decideLearning } from "@/app/api/cases/[caseId]/learning/proposals/[proposalId]/decisions/route";
import { POST as withdrawLearning } from "@/app/api/cases/[caseId]/learning/memories/[memoryId]/withdraw/route";
import { POST as createShared } from "@/app/api/cases/[caseId]/shared-memory/route";
import { POST as editShared } from "@/app/api/cases/[caseId]/shared-memory/proposals/[proposalId]/edits/route";

const actorId = "00000000-0000-4000-8000-000000000001";
const otherActorId = "00000000-0000-4000-8000-000000000002";
const caseId = "00000000-0000-4000-8000-000000000101";
const outcomeId = "00000000-0000-4000-8000-000000000201";
const planId = "00000000-0000-4000-8000-000000000301";
const proposalId = "00000000-0000-4000-8000-000000000401";
const memoryId = "00000000-0000-4000-8000-000000000501";
const key = "private-outcome-actor-binding-test";
const answers = {
  feltHeard: "yes",
  accurateRepresentation: "yes",
  agreementRealistic: "yes",
  activityEffect: "helped",
  communicationBehavior: "yes",
  privateReflection: "Fictional private wording.",
  shareableInsightDraft: null,
  privateSupportRequested: false,
};

const cases = [
  {
    name: "outcome read",
    method: "GET",
    body: undefined,
    service: dependencies.getOutcome,
    args: [actorId, caseId],
    invoke: (request: NextRequest) =>
      getOutcome(request, { params: Promise.resolve({ caseId }) }),
  },
  {
    name: "outcome save",
    method: "POST",
    body: {
      action: "save",
      expectedOutcomeVersion: 1,
      expectedPromptSchemaVersion: "private_outcome_v1",
      answers,
    },
    service: dependencies.write,
    args: [actorId, caseId],
    invoke: (request: NextRequest) =>
      writeOutcome(request, { params: Promise.resolve({ caseId }) }),
  },
  {
    name: "outcome skip",
    method: "POST",
    body: { expectedOutcomeVersion: 1 },
    service: dependencies.skip,
    args: [actorId, caseId, outcomeId],
    invoke: (request: NextRequest) =>
      skipOutcome(request, { params: Promise.resolve({ caseId, outcomeId }) }),
  },
  {
    name: "completion report",
    method: "POST",
    body: {
      expectedOutcomeVersion: 1,
      expectedPlanVersion: 1,
      expectedReportVersion: 0,
      completion: "completed",
    },
    service: dependencies.reportCompletion,
    args: [actorId, caseId, planId],
    invoke: (request: NextRequest) =>
      reportCompletion(request, {
        params: Promise.resolve({ caseId, planId }),
      }),
  },
  {
    name: "learning read",
    method: "GET",
    body: undefined,
    service: dependencies.getLearning,
    args: [actorId, caseId],
    invoke: (request: NextRequest) =>
      getLearning(request, { params: Promise.resolve({ caseId }) }),
  },
  {
    name: "learning generation",
    method: "POST",
    body: { expectedOutcomeId: outcomeId, expectedOutcomeVersion: 1 },
    service: dependencies.generate,
    args: [actorId, caseId],
    invoke: (request: NextRequest) =>
      generate(request, { params: Promise.resolve({ caseId }) }),
    fixture: "success",
  },
  {
    name: "learning edit",
    method: "POST",
    body: {
      expectedProposalVersion: 1,
      exactText: "Fictional private wording.",
    },
    service: dependencies.edit,
    args: [actorId, caseId, proposalId],
    invoke: (request: NextRequest) =>
      editLearning(request, {
        params: Promise.resolve({ caseId, proposalId }),
      }),
  },
  {
    name: "learning decision",
    method: "POST",
    body: { expectedProposalVersion: 1, decision: "approve" },
    service: dependencies.decide,
    args: [actorId, caseId, proposalId],
    invoke: (request: NextRequest) =>
      decideLearning(request, {
        params: Promise.resolve({ caseId, proposalId }),
      }),
  },
  {
    name: "private memory withdrawal",
    method: "POST",
    body: { expectedMemoryVersion: 1 },
    service: dependencies.withdraw,
    args: [actorId, caseId, memoryId],
    invoke: (request: NextRequest) =>
      withdrawLearning(request, {
        params: Promise.resolve({ caseId, memoryId }),
      }),
  },
  {
    name: "shared proposal create",
    method: "POST",
    body: {
      expectedPrivateProposalVersion: 1,
      target: "case_limited_perspective",
    },
    service: dependencies.createProposal,
    args: [actorId, caseId],
    invoke: (request: NextRequest) =>
      createShared(request, { params: Promise.resolve({ caseId }) }),
  },
  {
    name: "shared proposal edit",
    method: "POST",
    body: {
      expectedProposalVersion: 1,
      exactText: "Fictional private wording.",
    },
    service: dependencies.editProposal,
    args: [actorId, caseId, proposalId],
    invoke: (request: NextRequest) =>
      editShared(request, { params: Promise.resolve({ caseId, proposalId }) }),
  },
] as const;

function request(
  method: "GET" | "POST",
  body: object | undefined,
  expectedActor?: string,
) {
  const headers = new Headers();
  if (expectedActor !== undefined)
    headers.set("X-Emorapy-Expected-Principal", expectedActor);
  if (method === "POST") {
    headers.set("Content-Type", "application/json");
    headers.set("Idempotency-Key", key);
  }
  return new NextRequest("http://localhost/api/private-outcome-test", {
    method,
    headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  dependencies.principal.mockResolvedValue({ id: actorId });
  dependencies.getOutcome.mockResolvedValue({ caseId });
  dependencies.getLearning.mockResolvedValue({ caseId });
  for (const item of cases) {
    if (item.method === "POST") {
      item.service.mockResolvedValue({
        outcome: { caseId },
        learning: { caseId },
        memory: { caseId },
        receipt: { commandType: item.name },
      });
    }
  }
});

describe.each(cases)("$name expected-principal boundary", (item) => {
  it.each([
    { actor: "", status: 400, name: "empty" },
    { actor: "not-a-uuid", status: 400, name: "malformed" },
    { actor: otherActorId, status: 401, name: "different" },
  ])("rejects $name before service access", async ({ actor, status }) => {
    const response = await item.invoke(request(item.method, item.body, actor));
    expect(response.status).toBe(status);
    expect(item.service).not.toHaveBeenCalled();
  });

  it.each([
    { actor: actorId, name: "matching" },
    { actor: undefined, name: "absent" },
  ])("preserves $name callers and service arguments", async ({ actor }) => {
    const response = await item.invoke(request(item.method, item.body, actor));
    expect(response.status).toBe(200);
    const expectedArgs = item.body
      ? [
          ...item.args,
          {
            ...item.body,
            idempotencyKey: key,
            ...("fixture" in item ? { fixture: item.fixture } : {}),
          },
        ]
      : item.args;
    expect(item.service).toHaveBeenCalledExactlyOnceWith(...expectedArgs);
  });
});
