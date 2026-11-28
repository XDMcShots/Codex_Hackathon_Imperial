import { describe, expect, it } from "vitest";

import {
  createRelationshipResumeProposalRequestSchema,
  createRelationshipProposalRequestSchema,
  decideRelationshipResumeProposalRequestSchema,
  decideRelationshipProposalRequestSchema,
  editRelationshipProposalRequestSchema,
  relationshipLifecycleCommandRequestSchema,
  withdrawRelationshipResumeProposalRequestSchema,
} from "@/server/domain/relationship/relationship-request-schemas";

describe("relationship request schemas", () => {
  it("[EMO-REL-LINK-008][FR-REL-004][NFR-SEC-002] rejects caller-supplied authority fields", () => {
    const validCreate = {
      inviteeUserId: "7a2f383a-8572-481a-b595-3ac715380304",
      neutralLabel: "Working through things together",
      expiresAt: "2026-08-01T23:59:59.000Z",
    };

    expect(
      createRelationshipProposalRequestSchema.safeParse(validCreate).success,
    ).toBe(true);
    expect(
      createRelationshipProposalRequestSchema.safeParse({
        ...validCreate,
        initiatorUserId: "a5143502-2a22-4031-986a-89363865d0df",
      }).success,
    ).toBe(false);
    expect(
      editRelationshipProposalRequestSchema.safeParse({
        expectedVersion: 1,
        neutralLabel: validCreate.neutralLabel,
        expiresAt: validCreate.expiresAt,
        actorUserId: "a5143502-2a22-4031-986a-89363865d0df",
      }).success,
    ).toBe(false);
    expect(
      decideRelationshipProposalRequestSchema.safeParse({
        proposalVersion: 1,
        expectedVersion: 1,
        decision: "accept",
        relationshipId: "a5143502-2a22-4031-986a-89363865d0df",
      }).success,
    ).toBe(false);
  });

  it("[EMO-REL-PAUSE-006][EMO-REL-UNLINK-006][FR-REL-003] keeps lifecycle authority server-derived", () => {
    expect(
      relationshipLifecycleCommandRequestSchema.safeParse({
        expectedVersion: 2,
      }).success,
    ).toBe(true);
    expect(
      relationshipLifecycleCommandRequestSchema.safeParse({
        expectedVersion: 2,
        actorUserId: "a5143502-2a22-4031-986a-89363865d0df",
      }).success,
    ).toBe(false);
    expect(
      createRelationshipResumeProposalRequestSchema.safeParse({
        expectedRelationshipVersion: 2,
        expiresAt: "2026-08-01T23:59:59.000Z",
        effectCopy: "Caller-selected widening",
      }).success,
    ).toBe(false);
    expect(
      decideRelationshipResumeProposalRequestSchema.safeParse({
        proposalVersion: 1,
        expectedRelationshipVersion: 2,
        decision: "accept",
        relationshipId: "a5143502-2a22-4031-986a-89363865d0df",
      }).success,
    ).toBe(false);
    expect(
      withdrawRelationshipResumeProposalRequestSchema.safeParse({
        proposalVersion: 1,
        expectedRelationshipVersion: 2,
      }).success,
    ).toBe(true);
  });
});
